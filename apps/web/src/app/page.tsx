import { countInstances } from "@terraloom/contracts";
import { MOCK_QUEUE_STATS, MOCK_WORLD_SOLUTION } from "@terraloom/contracts/mocks";

// Page de démarrage : prouve que le couloir Gemini lit les contrats et les mocks.
// À remplacer par la vraie page d'accueil (TRACK_GEMINI.md, jalon G1).
export default function HomePage() {
  const world = MOCK_WORLD_SOLUTION;
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-6 p-8">
      <h1 className="text-4xl font-semibold tracking-tight">Terraloom</h1>
      <p className="text-lg text-slate-300">Squelette prêt. Le monde simulé « {world.title} » est chargé depuis les contrats.</p>
      <dl className="grid grid-cols-2 gap-4 text-sm">
        <Stat label="Instances" value={countInstances(world)} />
        <Stat label="Lots (draw calls)" value={world.instances.length} />
        <Stat label="Terrain" value={`${world.terrain.resolution}² sur ${world.terrain.sizeM} m`} />
        <Stat label="Tâches en file" value={MOCK_QUEUE_STATS.queued} />
      </dl>
    </main>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-lg border border-slate-700 p-4">
      <dt className="text-slate-400">{label}</dt>
      <dd className="mt-1 text-2xl font-medium">{value}</dd>
    </div>
  );
}
