/**
 * `terraloom.lock` — version du catalogue figée par projet, comme un fichier de verrouillage de paquets.
 * Lu par toutes les opérations ; écrit par `build` s'il est absent, et par `lock` (remplacé seulement
 * sur demande). Fichier JSON stable : mêmes valeurs, mêmes octets.
 */
import { CONTRACTS_VERSION, Sha256Schema, z } from "@terraloom/contracts";
import { WORLD_SOLVER_NAME, WORLD_SOLVER_VERSION } from "@terraloom/world-solver";
import { TerraloomError } from "../errors";
import type { PlannedWrite, ProjectRoot } from "../io/project-root";

export const LOCK_FILE = "terraloom.lock";
const MAX_LOCK_BYTES = 64 * 1024;
const VersionSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,159}$/);

export const LockSchema = z.strictObject({
  lockVersion: z.literal(1),
  catalog: z.strictObject({
    /** Version effective (« <publiée>+starter-<n> » ou « starter-<n> »). */
    version: VersionSchema,
    /** Empreinte du catalogue effectif, socle compris. */
    contentSha256: Sha256Schema,
    source: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("starter") }),
      z.strictObject({
        kind: z.literal("cdn"),
        /** Adresse de l'instantané figé. */
        url: z.string().max(2048),
        /** Empreinte des octets de l'instantané. */
        sha256: Sha256Schema,
      }),
    ]),
  }),
  contractsVersion: VersionSchema,
  solver: z.strictObject({ name: z.string().regex(/^[@A-Za-z0-9/._-]{1,80}$/), version: VersionSchema }),
});
export type TerraloomLock = z.infer<typeof LockSchema>;

export function readLock(root: ProjectRoot): TerraloomLock | null {
  const bytes = root.read(LOCK_FILE, MAX_LOCK_BYTES);
  if (bytes === null) return null;
  const hint = `Corriger ou supprimer ${LOCK_FILE}, ou le régénérer avec « terraloom lock --update ».`;
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch (cause) {
    throw new TerraloomError("lock.invalid", `${LOCK_FILE} n'est pas un JSON lisible`, { hint, cause });
  }
  const parsed = LockSchema.safeParse(raw);
  if (!parsed.success) throw new TerraloomError("lock.invalid", `${LOCK_FILE} est invalide (${parsed.error.issues[0]?.path.join(".") || "racine"})`, { hint });
  return parsed.data;
}

export function makeLock(catalog: TerraloomLock["catalog"]): TerraloomLock {
  return { lockVersion: 1, catalog, contractsVersion: CONTRACTS_VERSION, solver: { name: WORLD_SOLVER_NAME, version: WORLD_SOLVER_VERSION } };
}

export function lockWrite(lock: TerraloomLock, consented = false): PlannedWrite {
  return { path: LOCK_FILE, data: new TextEncoder().encode(`${JSON.stringify(lock, null, 2)}\n`), text: true, mode: consented ? "consented" : "normal" };
}
