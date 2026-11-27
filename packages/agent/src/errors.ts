/** Échec attendu d'une opération : code stable, message pour l'agent, piste de résolution. */
export type TerraloomErrorCode =
  | "input.invalid"
  | "catalog.url_invalid"
  | "catalog.unreachable"
  | "catalog.too_large"
  | "catalog.invalid"
  | "catalog.hash_mismatch"
  | "catalog.file_missing"
  | "catalog.unknown_entry"
  | "lock.invalid"
  | "lock.mismatch"
  | "blueprint.missing"
  | "blueprint.invalid"
  | "blueprint.reserved_id"
  | "project.unsafe"
  | "path.outside"
  | "path.unreadable"
  | "path.too_large"
  | "godot.not_a_project"
  | "godot.project_unreadable"
  | "godot.addon_missing"
  | "build.conflict"
  | "build.failed"
  | "io.failed"
  | "aborted"
  | "internal";

export class TerraloomError extends Error {
  override readonly name = "TerraloomError";
  readonly hint: string | null;
  readonly details: Record<string, unknown> | null;
  constructor(
    readonly code: TerraloomErrorCode,
    message: string,
    options: { hint?: string; details?: Record<string, unknown>; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.hint = options.hint ?? null;
    this.details = options.details ?? null;
  }
}
