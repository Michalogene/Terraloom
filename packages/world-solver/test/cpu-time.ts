/**
 * Chronomètre des budgets de performance : temps CPU (ms) du seul thread JavaScript
 * (`process.threadCpuUsage`, Node ≥ 23.9), donc insensible à l'attente imposée par la suite
 * parallèle ; jamais supérieur au temps réel. Ailleurs, repli sur le temps réel.
 */
export function cpuTimer(): () => number {
  if (typeof process.threadCpuUsage !== "function") {
    const t0 = performance.now();
    return () => performance.now() - t0;
  }
  const start = process.threadCpuUsage();
  return () => {
    const { user, system } = process.threadCpuUsage(start);
    return (user + system) / 1000;
  };
}
