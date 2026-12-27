import { OPEN_SOURCE_REF_INDEX } from "./schema/entity-engine.js";

/**
 * Helper to identify unique constraint violations on a specific constraint.
 */
export function isUniqueViolation(
  err: unknown,
  constraintName?: string,
): boolean {
  const cause = err instanceof Error && "cause" in err ? err.cause : err;
  if (cause instanceof Error && "code" in cause && cause.code === "23505") {
    if (constraintName === undefined) {
      return true;
    }
    return (
      "constraint_name" in cause && cause.constraint_name === constraintName
    );
  }
  return false;
}

/**
 * A write that would give a source pair a second open, not deleted, work item in one workflow
 * (integration contract V3): the partial unique index refused it.
 */
export function isOpenSourceRefViolation(err: unknown): boolean {
  return isUniqueViolation(err, OPEN_SOURCE_REF_INDEX);
}

/** Partial unique index holding at most one active register version per flow (T21 R2/R7). */
export const OUTBOUND_DATA_REGISTER_ONE_ACTIVE_INDEX =
  "outbound_data_register_one_active";

/**
 * True when two concurrent writes tried to create an active outbound-data-register
 * version for the same (tenant_id, flow_kind, flow_id). Callers map this to 409 REGISTER_CONFLICT.
 */
export function isRegisterConflictViolation(err: unknown): boolean {
  return isUniqueViolation(err, OUTBOUND_DATA_REGISTER_ONE_ACTIVE_INDEX);
}

/**
 * Helper to identify check constraint violations on a specific constraint (or matching a prefix/suffix).
 */
export function isCheckViolation(
  err: unknown,
  match: string | ((constraintName: string) => boolean),
): boolean {
  const cause = err instanceof Error && "cause" in err ? err.cause : err;
  if (
    cause instanceof Error &&
    "code" in cause &&
    cause.code === "23514" &&
    "constraint_name" in cause &&
    typeof cause.constraint_name === "string"
  ) {
    if (typeof match === "function") {
      return match(cause.constraint_name);
    }
    return (
      cause.constraint_name.startsWith(match) ||
      cause.constraint_name.endsWith(match)
    );
  }
  return false;
}
